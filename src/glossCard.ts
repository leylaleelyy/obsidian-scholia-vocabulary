import { Notice, setIcon } from "obsidian";
import { Speech } from "./audio";
import { GLOSS_ACTIONS, isImageGenConfigured } from "./glossAi";
import {
  GlossAction,
  GlossRecord,
  GlossTurn,
  MARKER_COLORS,
  MarkerColor,
  NoteAnnotation,
  WebSource,
} from "./glossModel";
import { Definition } from "./model";
import { VocabStore } from "./store";

export interface GlossCardCallbacks {
  isActive: boolean;
  isBusy: boolean;
  onActivate: () => void;
  onCollapse: () => void;
  onJumpPara: (para: number) => void;
  onFollowUp: (question: string, opts?: { illustrate?: boolean }) => void;
  onRetry: () => void;
  onStop: () => void;
  onDelete: () => void;
  onRelatedAction: (action: GlossAction) => void;
  onIllustrate: () => void;
  onSaveWord: (def: Definition, quote?: string) => void;
}

/**
 * Renders a gloss-cn-style Answer markdown block safely into DOM:
 * - ==double equals== -> <mark class="key">
 * - [¶n] -> clickable <button class="cite">¶n</button>
 * - [n] -> clickable <a class="cite cite-web">n</a> (when webSources exist)
 * - **bold**, *italic*, `code`, bullet/ordered lists
 */
export function renderGlossMarkdown(
  container: HTMLElement,
  text: string,
  opts: {
    streaming?: boolean;
    webSources?: WebSource[];
    onJumpPara: (para: number) => void;
  }
): void {
  container.empty();
  const blocks = text.split(/\n{2,}/);

  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    const lines = trimmed.split("\n");
    const isUl = lines.every((l) => /^\s*[-*]\s+/.test(l));
    const isOl = lines.every((l) => /^\s*\d+\.\s+/.test(l));

    if (isUl || isOl) {
      const listEl = container.createEl(isUl ? "ul" : "ol");
      for (const l of lines) {
        const li = listEl.createEl("li");
        const content = l.replace(/^\s*(?:[-*]|\d+\.)\s+/, "");
        renderInline(li, content, opts);
      }
    } else {
      const p = container.createEl("p");
      lines.forEach((l, idx) => {
        if (idx > 0) p.appendChild(document.createElement("br"));
        renderInline(p, l, opts);
      });
    }
  }

  if (opts.streaming) {
    container.createSpan({ cls: "caret" });
  }
}

function renderInline(
  parent: HTMLElement,
  text: string,
  opts: { webSources?: WebSource[]; onJumpPara: (para: number) => void }
): void {
  // Tokenize ==key==, **bold**, *italic*, `code`, [¶n], [n]
  const pattern = /(==.+?==|\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[¶\d+\]|\[\d+\])/g;
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = pattern.exec(text)) !== null) {
    if (m.index > last) {
      parent.appendText(text.slice(last, m.index));
    }
    const tok = m[0];
    if (tok.startsWith("==") && tok.endsWith("==") && tok.length > 4) {
      const mark = parent.createEl("mark", { cls: "key" });
      renderInline(mark, tok.slice(2, -2), opts);
    } else if (tok.startsWith("**") && tok.endsWith("**")) {
      parent.createEl("strong", { text: tok.slice(2, -2) });
    } else if (tok.startsWith("*") && tok.endsWith("*")) {
      parent.createEl("em", { text: tok.slice(1, -1) });
    } else if (tok.startsWith("`") && tok.endsWith("`")) {
      parent.createEl("code", { text: tok.slice(1, -1) });
    } else if (tok.startsWith("[¶")) {
      const n = parseInt(tok.slice(2, -1), 10);
      const btn = parent.createEl("button", {
        cls: "cite",
        text: `¶${n}`,
        attr: { type: "button", title: `Jump to paragraph ${n}` },
      });
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        opts.onJumpPara(n);
      });
    } else if (/^\[\d+\]$/.test(tok)) {
      const n = parseInt(tok.slice(1, -1), 10);
      const src = opts.webSources?.find((s) => s.n === n);
      const safeHref = safeExternalUrl(src?.url);
      if (src && safeHref) {
        parent.createEl("a", {
          cls: "cite cite-web",
          text: String(n),
          attr: { href: safeHref, target: "_blank", rel: "noopener noreferrer", title: src.title },
        });
      } else {
        parent.appendText(tok);
      }
    }
    last = m.index + tok.length;
  }

  if (last < text.length) {
    parent.appendText(text.slice(last));
  }
}

function safeExternalUrl(raw: string | undefined): string {
  const u = (raw ?? "").trim();
  return /^https?:\/\//i.test(u) ? u : "";
}

let activeLightboxCleanup: (() => void) | null = null;

export function closeImageLightbox(): void {
  if (activeLightboxCleanup) {
    const fn = activeLightboxCleanup;
    activeLightboxCleanup = null;
    fn();
  }
}

function extractGist(text: string): string {
  const marked = [...text.matchAll(/==(.+?)==/g)].map((m) => m[1].replace(/\[¶\d+\]/g, "").trim()).filter(Boolean);
  if (marked.length > 0) {
    const joined = marked.join(" · ");
    return joined.slice(0, 180) + (joined.length > 180 ? "…" : "");
  }
  const clean = text.replace(/\[¶\d+\]/g, "").replace(/\*\*|\*|`/g, "").replace(/\s+/g, " ").trim();
  const sentences = clean.split(/(?<=[。！？.!?])\s*/).filter(Boolean);
  const picked = sentences.slice(0, 2).join(" ") || clean;
  return picked.slice(0, 180) + (picked.length > 180 ? "…" : "");
}

export function renderGlossCard(
  parent: HTMLElement,
  record: GlossRecord,
  store: VocabStore,
  cb: GlossCardCallbacks
): HTMLElement {
  const zh = store.settings.lang === "zh";
  const card = parent.createDiv({
    cls: `gloss${record.collapsed ? " is-collapsed" : ""}${cb.isActive ? " is-active" : ""}`,
    attr: { "data-gloss-id": record.id, "data-action": record.action },
  });

  const actionInfo = GLOSS_ACTIONS[record.action];
  const actionLabel = zh ? actionInfo.labelZh : actionInfo.label;
  const firstAssistant = record.turns.find((t) => t.role === "assistant");
  const followUpCount = Math.max(0, record.turns.filter((t) => t.role === "user").length);
  const para = record.fromPara ?? record.atPara;

  if (record.collapsed) {
    const head = card.createDiv({ cls: "sv-g-collapsed-head" });
    const titleEl = head.createDiv({ cls: "sv-g-collapsed-title" });
    if (record.action === "define") {
      const wordText = record.definition?.word || record.quote?.trim() || actionLabel;
      const posText = record.definition?.partOfSpeech ? ` · ${record.definition.partOfSpeech}` : "";
      const ipaText = record.definition?.pronunciation ? ` ${record.definition.pronunciation}` : "";
      titleEl.createSpan({ cls: "sv-g-action-tag", text: wordText });
      if (posText || ipaText) {
        titleEl.createSpan({ cls: "sv-g-collapsed-quote-inline", text: `${posText}${ipaText}` });
      }
    } else if (record.question?.trim()) {
      titleEl.createSpan({ cls: "sv-g-action-tag", text: record.question.trim() });
    } else {
      titleEl.createSpan({ cls: "sv-g-action-tag", text: actionLabel });
      if (record.quote?.trim()) {
        const q = record.quote.trim().slice(0, 64) + (record.quote.trim().length > 64 ? "…" : "");
        titleEl.createSpan({ cls: "sv-g-collapsed-quote-inline", text: ` “${q}”` });
      }
    }

    const meta = head.createDiv({ cls: "sv-g-collapsed-meta" });
    const thumbUrl = record.imageDataUrl || firstAssistant?.images?.[0]?.dataUrl;
    if (thumbUrl) {
      const ic = meta.createSpan({ cls: "sv-g-img-badge" });
      setIcon(ic, "image");
    }
    if (followUpCount > 0) {
      meta.createSpan({ cls: "sv-g-follow-badge", text: `+${followUpCount}` });
    }
    if (para) {
      const cite = meta.createEl("button", {
        cls: "cite",
        text: `¶${para}`,
        attr: { type: "button", title: zh ? "跳回原文段落" : "Jump to paragraph" },
      });
      cite.addEventListener("click", (e) => {
        e.stopPropagation();
        cb.onJumpPara(para);
      });
    }

    if (record.definition) {
      const d = record.definition;
      if (d.native) card.createDiv({ cls: "sv-g-collapsed-gist", text: d.native });
      if (d.english) card.createDiv({ cls: "sv-g-collapsed-dict-en", text: d.english });
    } else if (record.analysis) {
      if (record.analysis.translation) {
        card.createDiv({ cls: "sv-g-collapsed-gist", text: record.analysis.translation });
      }
      if (record.analysis.simplified) {
        card.createDiv({ cls: "sv-g-collapsed-dict-en", text: record.analysis.simplified });
      }
    } else if (firstAssistant?.loading && !firstAssistant.text) {
      card.createDiv({ cls: "sv-g-collapsed-gist", text: zh ? "正在生成…" : "Writing…" });
    } else if (firstAssistant?.text) {
      card.createDiv({ cls: "sv-g-collapsed-gist", text: extractGist(firstAssistant.text) });
    }

    if (thumbUrl) {
      const tw = card.createDiv({ cls: "sv-g-collapsed-thumb-wrap" });
      tw.createEl("img", {
        cls: "sv-g-collapsed-thumb",
        attr: { src: thumbUrl, alt: record.quote ?? actionLabel },
      });
    }

    card.addEventListener("click", () => cb.onActivate());
    return card;
  }

  // Expanded state
  const header = card.createDiv({ cls: "sv-g-header" });
  const headerLeft = header.createDiv({ cls: "sv-g-header-left" });
  headerLeft.createSpan({ cls: "sv-g-action-tag", text: actionLabel });
  if (para) {
    const paraLabel =
      record.toPara && record.toPara !== para ? `¶${para}–${record.toPara}` : `¶${para}`;
    const cite = headerLeft.createEl("button", {
      cls: "cite",
      text: paraLabel,
      attr: { type: "button", title: zh ? "跳回原文段落" : "Jump to paragraph" },
    });
    cite.addEventListener("click", (e) => {
      e.stopPropagation();
      cb.onJumpPara(para);
    });
  }
  if (followUpCount > 0) {
    headerLeft.createSpan({ cls: "sv-g-follow-badge", text: `+${followUpCount}` });
  }

  const collapseBtn = header.createEl("button", {
    cls: "sv-g-icon-btn",
    attr: { type: "button", title: zh ? "收起 (Esc)" : "Collapse (Esc)" },
  });
  setIcon(collapseBtn, "minimize-2");
  collapseBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    cb.onCollapse();
  });

  if (record.imageDataUrl) {
    const fig = card.createDiv({ cls: "sv-g-image-wrap" });
    const imgEl = fig.createEl("img", {
      cls: "sv-g-image",
      attr: { src: record.imageDataUrl, alt: record.quote ?? "Note image" },
    });
    if (para) {
      imgEl.style.cursor = "pointer";
      imgEl.setAttr("title", zh ? `点击跳回原文 ¶${para}` : `Jump to source ¶${para}`);
      fig.addEventListener("click", (e) => {
        e.stopPropagation();
        cb.onJumpPara(para);
      });
    }
  }
  if (record.quote) {
    const qEl = card.createDiv({ cls: "sv-g-quote", text: record.quote.trim() });
    if (para) {
      qEl.style.cursor = "pointer";
      qEl.setAttr("title", zh ? `点击跳回原文 ¶${para}` : `Jump to source ¶${para}`);
      qEl.addEventListener("click", (e) => {
        e.stopPropagation();
        cb.onJumpPara(para);
      });
    }
  }
  if (record.question) {
    card.createDiv({ cls: "sv-g-question", text: record.question.trim() });
  }

  // Body
  const body = card.createDiv({ cls: "gloss-body" });

  if (record.definition) {
    renderInlineWordCard(body, record.definition, record.quote, store, cb);
  } else if (record.analysis) {
    renderInlineAnalysisCard(body, record.analysis, record.quote, store, cb);
  }

  record.turns.forEach((turn, idx) => {
    if (turn.role === "user") {
      const u = body.createDiv({ cls: "sv-g-followup-q" });
      const ic = u.createSpan({ cls: "sv-g-followup-ic" });
      setIcon(ic, "corner-down-right");
      u.createSpan({ text: turn.text });
      return;
    }

    // If structured definition/analysis already rendered for the first turn and no text, skip empty turn
    if (idx === 0 && (record.definition || record.analysis) && !turn.text && !turn.loading && !turn.error) {
      return;
    }

    renderTurnBody(body, turn, zh, cb.onJumpPara);
  });

  // Related quick-switch actions (Explain / Dictionary / Analyze / Illustrate)
  if (record.quote && record.action !== "explain_image") {
    const related = card.createDiv({ cls: "related-reading-actions" });
    const switchers: GlossAction[] = ["explain", "define", "simplify", "illustrate"];
    for (const act of switchers) {
      if (act === record.action) continue;
      const info = GLOSS_ACTIONS[act];
      const pill = related.createEl("button", {
        cls: "sv-g-related-pill",
        text: zh ? info.labelZh : info.label,
        attr: { type: "button", title: zh ? info.hintZh : info.hint },
      });
      pill.addEventListener("click", (e) => {
        e.stopPropagation();
        cb.onRelatedAction(act);
      });
    }
  }

  // Footer: receipt + actions
  const lastAssistant = [...record.turns].reverse().find((t) => t.role === "assistant");
  const footer = card.createDiv({ cls: "sv-g-footer" });
  const receipt = footer.createDiv({ cls: "sv-g-receipt" });
  if (lastAssistant?.model) {
    const tok = lastAssistant.tokens;
    const tokText = tok
      ? ` · ${tok.prompt + tok.completion} tok${tok.cached ? ` (${tok.cached} cached)` : ""}`
      : "";
    receipt.setText(`${lastAssistant.model}${tokText}`);
  }

  const actions = footer.createDiv({ cls: "sv-g-actions" });
  if (cb.isBusy) {
    const stopBtn = actions.createEl("button", {
      cls: "sv-g-icon-btn is-danger",
      attr: { type: "button", title: zh ? "停止生成" : "Stop" },
    });
    setIcon(stopBtn, "square");
    stopBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      cb.onStop();
    });
  } else {
    if (record.quote) {
      const imgBtn = actions.createEl("button", {
        cls: "sv-g-icon-btn",
        attr: { type: "button", title: zh ? "生成配图解释" : "Illustrate" },
      });
      setIcon(imgBtn, "image");
      imgBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        cb.onIllustrate();
      });
    }

    const retryBtn = actions.createEl("button", {
      cls: "sv-g-icon-btn",
      attr: { type: "button", title: zh ? "重新生成" : "Retry" },
    });
    setIcon(retryBtn, "rotate-ccw");
    retryBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      cb.onRetry();
    });

    const copyBtn = actions.createEl("button", {
      cls: "sv-g-icon-btn",
      attr: { type: "button", title: zh ? "复制回答" : "Copy answer" },
    });
    setIcon(copyBtn, "copy");
    copyBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const txt = record.definition
        ? `${record.definition.word}: ${record.definition.native || record.definition.english}`
        : record.analysis
        ? `${record.analysis.simplified}\n${record.analysis.translation}`
        : record.turns
            .filter((t) => t.role === "assistant" && t.text)
            .map((t) => t.text)
            .join("\n\n");
      if (txt) {
        await navigator.clipboard.writeText(txt);
        setIcon(copyBtn, "check");
        new Notice(zh ? "已复制到剪贴板" : "Copied to clipboard");
        setTimeout(() => setIcon(copyBtn, "copy"), 1500);
      }
    });
  }

  const delBtn = actions.createEl("button", {
    cls: "sv-g-icon-btn",
    attr: { type: "button", title: zh ? "删除卡片" : "Delete" },
  });
  setIcon(delBtn, "trash-2");
  delBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    cb.onDelete();
  });

  // Follow-up input form (defaults to text; optional image toggle when Image Gen is configured)
  const form = card.createEl("form", { cls: "sv-g-followup-form" });
  const input = form.createEl("input", {
    cls: "sv-g-followup-input",
    attr: {
      type: "text",
      placeholder: zh ? "继续追问…" : "Ask a follow-up…",
    },
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      input.blur();
    }
  });
  let followUpIllustrate = false;
  if (isImageGenConfigured(store.settings)) {
    const imgToggle = form.createEl("button", {
      cls: "sv-gm-tool-toggle",
      attr: { type: "button", title: zh ? "本次追问附带配图" : "Illustrate this follow-up" },
    });
    setIcon(imgToggle, "image");
    imgToggle.addEventListener("click", (e) => {
      e.stopPropagation();
      followUpIllustrate = !followUpIllustrate;
      imgToggle.toggleClass("is-on", followUpIllustrate);
    });
  }
  const submitBtn = form.createEl("button", {
    cls: "sv-g-followup-submit",
    attr: { type: "submit", title: zh ? "发送" : "Send" },
  });
  setIcon(submitBtn, "arrow-up");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q || cb.isBusy) return;
    const withImg = followUpIllustrate;
    followUpIllustrate = false;
    form.querySelector(".sv-gm-tool-toggle")?.removeClass("is-on");
    input.value = "";
    cb.onFollowUp(q, withImg ? { illustrate: true } : undefined);
  });

  card.addEventListener("click", (e) => {
    if (!cb.isActive && !(e.target as HTMLElement)?.closest("button, a, input")) {
      cb.onActivate();
    }
  });

  return card;
}

function renderTurnBody(
  parent: HTMLElement,
  turn: GlossTurn,
  zh: boolean,
  onJumpPara: (para: number) => void
): void {
  const wrap = parent.createDiv({ cls: "sv-g-turn" });

  if (turn.searching) {
    wrap.createDiv({
      cls: "sv-g-status-line",
      text: zh ? `正在联网检索「${turn.searching}」…` : `Searching web for “${turn.searching}”…`,
    });
  }
  if (turn.generatingImage) {
    wrap.createDiv({
      cls: "sv-g-status-line",
      text: zh ? "正在生成配图…" : "Generating illustration…",
    });
  }

  if (turn.images?.length) {
    for (const img of turn.images) {
      const fig = wrap.createDiv({ cls: "sv-g-image-wrap" });
      const el = fig.createEl("img", {
        cls: "sv-g-image",
        attr: {
          src: img.dataUrl,
          alt: img.prompt,
          title: zh ? "点击放大查看" : "Click to enlarge",
        },
      });
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        openImageLightbox(img.dataUrl, img.prompt, zh);
      });

      const actions = fig.createDiv({ cls: "sv-g-image-actions" });
      const copyBtn = actions.createEl("button", {
        cls: "sv-g-image-btn",
        attr: { type: "button", title: zh ? "复制图片" : "Copy image" },
      });
      setIcon(copyBtn.createSpan({ cls: "sv-g-image-btn-ico" }), "copy");
      copyBtn.createSpan({ text: zh ? "复制" : "Copy" });
      copyBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void copyImageToClipboard(img.dataUrl, zh);
      });

      const saveBtn = actions.createEl("button", {
        cls: "sv-g-image-btn",
        attr: { type: "button", title: zh ? "保存图片" : "Save image" },
      });
      setIcon(saveBtn.createSpan({ cls: "sv-g-image-btn-ico" }), "download");
      saveBtn.createSpan({ text: zh ? "保存" : "Save" });
      saveBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void saveImageFile(img.dataUrl, zh);
      });
    }
  }

  if (turn.error) {
    wrap.createDiv({ cls: "sv-g-error", text: turn.error });
  } else if (turn.loading && !turn.text) {
    const skel = wrap.createDiv({ cls: "sv-g-shimmer-wrap" });
    skel.createDiv({ cls: "shimmer sv-g-shimmer-1" });
    skel.createDiv({ cls: "shimmer sv-g-shimmer-2" });
    skel.createDiv({ cls: "shimmer sv-g-shimmer-3" });
  } else if (turn.text) {
    const ans = wrap.createDiv({ cls: "sv-g-answer" });
    renderGlossMarkdown(ans, turn.text, {
      streaming: turn.loading,
      webSources: turn.webSources,
      onJumpPara,
    });
  }

  if (turn.truncated) {
    wrap.createDiv({
      cls: "sv-g-truncated",
      text: zh ? "（回答因长度限制被截断）" : "(Response truncated due to length limit)",
    });
  }

  if (turn.webSources?.length) {
    const ol = wrap.createEl("ol", { cls: "sources sv-g-sources" });
    for (const s of turn.webSources) {
      const li = ol.createEl("li");
      const safeHref = safeExternalUrl(s.url);
      const label = `[${s.n}] ${s.title} (${s.site})`;
      if (safeHref) {
        li.createEl("a", {
          text: label,
          attr: { href: safeHref, target: "_blank", rel: "noopener noreferrer" },
        });
      } else {
        li.createSpan({ text: label });
      }
    }
  }
}

function renderInlineWordCard(
  parent: HTMLElement,
  def: Definition,
  quote: string | undefined,
  store: VocabStore,
  cb: GlossCardCallbacks
): void {
  const zh = store.settings.lang === "zh";
  const box = parent.createDiv({ cls: "study-inline dictionary-content" });
  const head = box.createDiv({ cls: "sv-si-head" });
  const titleWrap = head.createDiv({ cls: "sv-si-word-wrap" });
  titleWrap.createSpan({ cls: "sv-si-word", text: def.word });
  if (def.partOfSpeech) titleWrap.createSpan({ cls: "sv-si-pos", text: def.partOfSpeech });
  if (def.pronunciation) titleWrap.createSpan({ cls: "sv-si-ipa", text: def.pronunciation });

  const btns = head.createDiv({ cls: "sv-si-btns" });
  const speakBtn = btns.createEl("button", {
    cls: "sv-g-icon-btn",
    attr: { type: "button", title: zh ? "朗读" : "Pronounce" },
  });
  setIcon(speakBtn, "volume-2");
  speakBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    Speech.say(def.word, store.settings.accent);
  });

  const saved = Boolean(store.findByWord(def.word));
  const saveBtn = btns.createEl("button", {
    cls: `sv-si-save-btn${saved ? " is-saved" : ""}`,
    text: saved ? (zh ? "已收藏" : "Saved") : (zh ? "加入生词本" : "Save word"),
    attr: { type: "button" },
  });
  saveBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    cb.onSaveWord(def, quote);
    saveBtn.addClass("is-saved");
    saveBtn.setText(zh ? "已收藏" : "Saved");
  });

  if (def.native) box.createDiv({ cls: "sv-si-native", text: def.native });
  if (def.english) box.createDiv({ cls: "sv-si-english", text: def.english });
}

function renderInlineAnalysisCard(
  parent: HTMLElement,
  analysis: NonNullable<GlossRecord["analysis"]>,
  quote: string | undefined,
  store: VocabStore,
  cb: GlossCardCallbacks
): void {
  const zh = store.settings.lang === "zh";
  const box = parent.createDiv({ cls: "study-inline" });
  const tabsBar = box.createDiv({ cls: "study-tabs" });
  const content = box.createDiv({ cls: "study-content" });

  type TabKey = "simple" | "words" | "structure" | "translation";
  const tabs: { key: TabKey; label: string }[] = [
    { key: "simple", label: zh ? "简化" : "Simplified" },
    { key: "words", label: zh ? `词汇 (${analysis.vocabulary.length})` : `Words (${analysis.vocabulary.length})` },
    { key: "structure", label: zh ? "结构" : "Structure" },
    { key: "translation", label: zh ? "译文" : "Translation" },
  ];
  let activeTab: TabKey = "simple";

  const drawTab = () => {
    tabsBar.querySelectorAll(".study-tab").forEach((el) => {
      el.toggleClass("is-active", (el as HTMLElement).dataset.tab === activeTab);
    });
    content.empty();

    if (activeTab === "simple") {
      content.createDiv({ cls: "sv-sa-block", text: analysis.simplified || "—" });
      if (analysis.chunks.length > 0) {
        const chunksWrap = content.createDiv({ cls: "sv-sa-chunks" });
        for (const c of analysis.chunks) {
          chunksWrap.createSpan({ cls: "sv-sa-chunk", text: c });
        }
      }
    } else if (activeTab === "words") {
      if (analysis.vocabulary.length === 0) {
        content.createDiv({ cls: "sv-sa-muted", text: zh ? "无重点词汇" : "No key vocabulary extracted." });
      } else {
        for (const v of analysis.vocabulary) {
          const row = content.createDiv({ cls: "sv-sa-vocab-row" });
          const left = row.createDiv({ cls: "sv-sa-vocab-left" });
          left.createSpan({ cls: "sv-si-word", text: v.word });
          if (v.partOfSpeech) left.createSpan({ cls: "sv-si-pos", text: v.partOfSpeech });
          if (v.pronunciation) left.createSpan({ cls: "sv-si-ipa", text: v.pronunciation });
          left.createDiv({ cls: "sv-sa-vocab-mean", text: v.native || v.english });
          const already = Boolean(store.findByWord(v.word));
          const btn = row.createEl("button", {
            cls: `sv-si-save-btn${already ? " is-saved" : ""}`,
            text: already ? (zh ? "已存" : "Saved") : (zh ? "收藏" : "Save"),
            attr: { type: "button" },
          });
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            cb.onSaveWord(v, quote);
            btn.addClass("is-saved");
            btn.setText(zh ? "已存" : "Saved");
          });
        }
      }
    } else if (activeTab === "structure") {
      if (analysis.backbone) {
        const bb = content.createDiv({ cls: "sv-sa-section" });
        bb.createDiv({ cls: "sv-sa-label", text: zh ? "句子主干" : "Core Backbone" });
        bb.createDiv({ cls: "sv-sa-block", text: analysis.backbone });
      }
      if (analysis.grammar.length > 0) {
        const gr = content.createDiv({ cls: "sv-sa-section" });
        gr.createDiv({ cls: "sv-sa-label", text: zh ? "语法解析" : "Grammar" });
        for (const g of analysis.grammar) {
          const item = gr.createDiv({ cls: "sv-sa-grammar-item" });
          item.createDiv({ cls: "sv-sa-grammar-part", text: g.part });
          item.createDiv({ cls: "sv-sa-grammar-exp", text: g.explanation });
        }
      }
    } else {
      content.createDiv({ cls: "sv-sa-block", text: analysis.translation || "—" });
    }
  };

  for (const t of tabs) {
    const btn = tabsBar.createEl("button", {
      cls: `study-tab${t.key === activeTab ? " is-active" : ""}`,
      text: t.label,
      attr: { type: "button", "data-tab": t.key },
    });
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      activeTab = t.key;
      drawTab();
    });
  }

  drawTab();
}

export function renderNoteCard(
  parent: HTMLElement,
  ann: NoteAnnotation,
  store: VocabStore,
  cb: {
    isActive: boolean;
    onActivate: () => void;
    onJumpPara: (para: number) => void;
    onChangeColor: (color: MarkerColor) => void;
    onUpdateNote: (text: string) => void;
    onDelete: () => void;
  }
): HTMLElement {
  const zh = store.settings.lang === "zh";
  const card = parent.createDiv({
    cls: `gloss sv-note-card${cb.isActive ? " is-active" : ""}`,
    attr: { "data-note-id": ann.id },
  });

  const head = card.createDiv({ cls: "sv-g-header" });
  const left = head.createDiv({ cls: "sv-g-header-left" });
  left.createSpan({ cls: `sv-note-dot sv-marker-${ann.color}` });
  left.createSpan({ cls: "sv-g-action-tag", text: zh ? "批注" : "Note" });
  if (ann.para) {
    const cite = left.createEl("button", {
      cls: "cite",
      text: `¶${ann.para}`,
      attr: { type: "button" },
    });
    cite.addEventListener("click", (e) => {
      e.stopPropagation();
      cb.onJumpPara(ann.para!);
    });
  }

  const right = head.createDiv({ cls: "sv-g-actions" });
  for (const c of MARKER_COLORS) {
    const dot = right.createEl("button", {
      cls: `lens-dot sv-marker-${c}${ann.color === c ? " is-on" : ""}`,
      attr: { type: "button", title: c },
    });
    dot.addEventListener("click", (e) => {
      e.stopPropagation();
      cb.onChangeColor(c);
    });
  }
  let deleted = false;
  let blurTimer: number | null = null;
  const del = right.createEl("button", {
    cls: "sv-g-icon-btn",
    attr: { type: "button", title: zh ? "删除" : "Delete" },
  });
  setIcon(del, "trash-2");
  del.addEventListener("pointerdown", () => {
    deleted = true;
    if (blurTimer !== null) {
      window.clearTimeout(blurTimer);
      blurTimer = null;
    }
  });
  del.addEventListener("click", (e) => {
    e.stopPropagation();
    deleted = true;
    if (blurTimer !== null) {
      window.clearTimeout(blurTimer);
      blurTimer = null;
    }
    cb.onDelete();
  });

  card.createDiv({ cls: `sv-g-quote sv-note-quote-${ann.color}`, text: ann.quote });

  const ta = card.createEl("textarea", {
    cls: "sv-note-textarea",
    attr: {
      rows: "2",
      placeholder: zh ? "写下批注…" : "Write a note…",
    },
  });
  ta.value = ann.note ?? "";
  ta.addEventListener("pointerdown", (e) => e.stopPropagation());
  ta.addEventListener("click", (e) => e.stopPropagation());
  ta.addEventListener("blur", () => {
    if (deleted) return;
    const next = ta.value.trim();
    if (next !== (ann.note ?? "").trim()) {
      // Defer slightly so tapping a card button (color/delete) completes click before re-render
      blurTimer = window.setTimeout(() => {
        blurTimer = null;
        if (!deleted) cb.onUpdateNote(next);
      }, 120);
    }
  });

  card.addEventListener("click", (e) => {
    if ((e.target as HTMLElement)?.closest("button, a, input, textarea")) return;
    cb.onActivate();
  });
  return card;
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return await res.blob();
}

async function imageToPngBlob(dataUrl: string): Promise<Blob> {
  if (/^data:image\/png/i.test(dataUrl)) {
    return dataUrlToBlob(dataUrl);
  }
  const img = new Image();
  img.crossOrigin = "anonymous";
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Image load failed"));
    img.src = dataUrl;
  });
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.drawImage(img, 0, 0);
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("PNG encode failed"))),
      "image/png"
    );
  });
}

async function copyImageToClipboard(dataUrl: string, zh: boolean): Promise<void> {
  try {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
      throw new Error("ClipboardItem unsupported");
    }
    const pngBlob = await imageToPngBlob(dataUrl);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
    new Notice(zh ? "图片已复制到剪贴板" : "Image copied to clipboard");
  } catch {
    new Notice(
      zh ? "当前环境不支持直接复制图片，请点击「保存」" : "Copy not supported here; use Save instead"
    );
  }
}

async function saveImageFile(dataUrl: string, zh: boolean): Promise<void> {
  try {
    const blob = await dataUrlToBlob(dataUrl);
    const ext = blob.type.includes("png") ? "png" : blob.type.includes("webp") ? "webp" : "jpg";
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    const filename = `scholia-diagram-${stamp}.${ext}`;
    const file = new File([blob], filename, { type: blob.type || "image/jpeg" });

    const isMobile = document.body.classList.contains("is-mobile");
    if (isMobile && typeof navigator.share === "function" && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: filename });
      return;
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    new Notice(zh ? `已保存 ${filename}` : `Saved ${filename}`);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
    new Notice(zh ? "保存图片失败" : "Failed to save image");
  }
}

function openImageLightbox(src: string, alt: string, zh: boolean): void {
  closeImageLightbox();
  const existing = document.querySelector(".sv-g-lightbox");
  if (existing) existing.remove();

  const overlay = document.createElement("div");
  overlay.className = "sv-g-lightbox";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");

  const toolbar = document.createElement("div");
  toolbar.className = "sv-g-lightbox-toolbar";

  const copyBtn = document.createElement("button");
  copyBtn.className = "sv-g-lightbox-action";
  copyBtn.type = "button";
  setIcon(copyBtn, "copy");
  copyBtn.createSpan({ text: zh ? "复制" : "Copy" });
  copyBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    void copyImageToClipboard(src, zh);
  });

  const saveBtn = document.createElement("button");
  saveBtn.className = "sv-g-lightbox-action";
  saveBtn.type = "button";
  setIcon(saveBtn, "download");
  saveBtn.createSpan({ text: zh ? "保存" : "Save" });
  saveBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    void saveImageFile(src, zh);
  });

  const closeBtn = document.createElement("button");
  closeBtn.className = "sv-g-lightbox-close";
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", zh ? "关闭大图" : "Close preview");
  closeBtn.textContent = "×";

  toolbar.appendChild(copyBtn);
  toolbar.appendChild(saveBtn);
  toolbar.appendChild(closeBtn);

  const frame = document.createElement("div");
  frame.className = "sv-g-lightbox-frame";

  const img = document.createElement("img");
  img.className = "sv-g-lightbox-img";
  img.src = src;
  img.alt = alt || "";

  let zoomed = false;
  img.addEventListener("click", (e) => {
    e.stopPropagation();
    zoomed = !zoomed;
    overlay.classList.toggle("is-zoomed", zoomed);
  });

  frame.appendChild(img);
  overlay.appendChild(toolbar);
  overlay.appendChild(frame);

  const close = () => {
    window.removeEventListener("keydown", onKey);
    overlay.remove();
    if (activeLightboxCleanup === close) activeLightboxCleanup = null;
  };
  activeLightboxCleanup = close;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };
  window.addEventListener("keydown", onKey);
  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    close();
  });
  overlay.addEventListener("click", close);

  document.body.appendChild(overlay);
}
