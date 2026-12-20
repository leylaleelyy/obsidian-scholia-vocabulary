import { RangeSetBuilder, StateEffect } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
} from "@codemirror/view";
import { App, editorInfoField, MarkdownView } from "obsidian";
import { displayWord, VocabularyEntry } from "./model";
import { VocabStore, WordWiseItem, WordWiseLang } from "./store";

export const refreshHighlightsEffect = StateEffect.define<null>();

interface MatchMeta {
  kind: "vocab" | "ai";
  id: string;
  status?: VocabularyEntry["status"];
  gloss?: string;
  tooltip: string;
}

interface WordMatcher {
  regex: RegExp | null;
  byKey: Map<string, MatchMeta>;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Extract a concise inline gloss (like Kindle / Scholia Word Wise). */
export function extractShortGloss(
  entry: VocabularyEntry,
  mode: WordWiseLang
): string | undefined {
  // Mastered words stay clean without inline glosses
  if (entry.status === "mastered") return undefined;

  const pickNative = (): string | undefined => {
    let t = entry.definition.native?.trim();
    if (!t) return undefined;
    t = t.replace(/\s*[（(][^）)]*[）)]/g, "");
    const head = t.split(/[；;、,，/]/)[0]?.trim() ?? "";
    const cleaned = head.replace(/的$/, (m, offset, str) =>
      str.length >= 4 ? "" : m
    );
    if (!cleaned) return undefined;
    return cleaned.length > 10 ? `${cleaned.slice(0, 9)}…` : cleaned;
  };

  const pickEnglish = (): string | undefined => {
    let t = entry.definition.english?.trim();
    if (!t) return undefined;
    t = t.replace(/\s*\([^)]*\)/g, "");
    const head = t.split(/[;/,]/)[0]?.trim().replace(/[.:\s]+$/, "") ?? "";
    if (!head) return undefined;
    const words = head.split(/\s+/);
    if (words.length <= 3 && head.length <= 22) return head;
    return undefined;
  };

  if (mode === "english") return pickEnglish() ?? pickNative();
  if (mode === "native") return pickNative() ?? pickEnglish();
  return pickNative() ?? pickEnglish();
}

function tooltipForVocab(entry: VocabularyEntry): string {
  const d = entry.definition;
  const head = [displayWord(entry), d.partOfSpeech, d.pronunciation]
    .filter(Boolean)
    .join(" ");
  const meaning = [d.native, d.english].filter(Boolean).join(" — ");
  return meaning ? `${head}\n${meaning}` : head;
}

function buildMatcher(store: VocabStore, notePath?: string): WordMatcher {
  const byKey = new Map<string, MatchMeta>();
  const terms: string[] = [];
  const wwOn = store.settings.wordWiseEnabled;
  const wwLang = store.settings.wordWiseLang;

  // 1. Saved vocabulary entries (always highlighted; Word Wise gloss on non-mastered when enabled)
  for (const entry of store.all()) {
    const gloss = wwOn ? extractShortGloss(entry, wwLang) : undefined;
    const meta: MatchMeta = {
      kind: "vocab",
      id: entry.id,
      status: entry.status,
      gloss,
      tooltip: tooltipForVocab(entry),
    };
    const candidates = new Set<string>();
    const w1 = entry.surface.trim().toLowerCase();
    const w2 = entry.definition.word.trim().toLowerCase();
    if (w1 && /[a-z]/i.test(w1)) candidates.add(w1);
    if (w2 && /[a-z]/i.test(w2)) candidates.add(w2);
    for (const c of candidates) {
      if (!byKey.has(c)) {
        byKey.set(c, meta);
        terms.push(c);
      }
    }
  }

  // 2. AI Word Wise cached hints for this note (only when Word Wise is enabled)
  if (wwOn && notePath) {
    const aiItems: WordWiseItem[] = store.wordWiseCache[notePath] ?? [];
    for (const item of aiItems) {
      const key = item.word.trim().toLowerCase();
      if (!key || !/[a-z]/i.test(key) || byKey.has(key)) continue;
      byKey.set(key, {
        kind: "ai",
        id: key,
        gloss: item.meaning.trim(),
        tooltip: item.level
          ? `${item.word} (${item.level})\n${item.meaning}`
          : `${item.word}\n${item.meaning}`,
      });
      terms.push(key);
    }
  }

  if (terms.length === 0) return { regex: null, byKey };
  terms.sort((a, b) => b.length - a.length);
  const pattern = `\\b(?:${terms.map(escapeRegex).join("|")})\\b`;
  return { regex: new RegExp(pattern, "gi"), byKey };
}

// MARK: CodeMirror 6 Editor Extension (Live Preview & Source Mode)

export function createEditorHighlightExtension(store: VocabStore) {
  const matcherCache = new Map<string, WordMatcher>();
  const activeViews = new Set<EditorView>();

  const getMatcher = (notePath: string): WordMatcher => {
    let m = matcherCache.get(notePath);
    if (!m) {
      m = buildMatcher(store, notePath);
      matcherCache.set(notePath, m);
    }
    return m;
  };

  const unsubscribe = store.subscribe(() => {
    matcherCache.clear();
    for (const view of activeViews) {
      view.dispatch({ effects: refreshHighlightsEffect.of(null) });
    }
  });

  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private viewRef?: EditorView;

      constructor(view: EditorView) {
        activeViews.add(view);
        this.decorations = this.buildDecorations(view);
      }

      update(update: ViewUpdate): void {
        const refreshed = update.transactions.some((tr) =>
          tr.effects.some((e) => e.is(refreshHighlightsEffect))
        );
        if (update.docChanged || update.viewportChanged || refreshed) {
          this.decorations = this.buildDecorations(update.view);
        }
      }

      destroy(): void {
        if (this.viewRef) activeViews.delete(this.viewRef);
      }

      private buildDecorations(view: EditorView): DecorationSet {
        this.viewRef = view;
        const notePath = view.state.field(editorInfoField, false)?.file?.path ?? "";
        const { regex, byKey } = getMatcher(notePath);
        const annotations = notePath ? store.getAnnotations(notePath) : [];
        const glosses = notePath ? store.getGlosses(notePath) : [];
        if (!regex && annotations.length === 0 && glosses.length === 0) return Decoration.none;

        const doc = view.state.doc;

        // Skip YAML frontmatter
        let frontmatterEnd = 0;
        if (doc.lines >= 2 && doc.line(1).text.trim() === "---") {
          for (let ln = 2; ln <= Math.min(doc.lines, 80); ln++) {
            if (doc.line(ln).text.trim() === "---") {
              frontmatterEnd = doc.line(ln).to;
              break;
            }
          }
        }

        const spans: Array<{
          from: number;
          to: number;
          cls: string;
          attrs: Record<string, string>;
        }> = [];
        const zh = store.settings.lang === "zh";

        for (const { from, to } of view.visibleRanges) {
          const startPos = Math.max(from, frontmatterEnd);
          if (startPos >= to) continue;

          const slice = doc.sliceString(startPos, to);

          if (regex) {
            regex.lastIndex = 0;
            let m: RegExpExecArray | null;
            while ((m = regex.exec(slice)) !== null) {
              const matched = m[0];
              const meta = byKey.get(matched.toLowerCase());
              if (!meta) continue;
              const absFrom = startPos + m.index;
              const absTo = absFrom + matched.length;

              const clsParts =
                meta.kind === "vocab"
                  ? ["sv-hl-word", `sv-hl-${meta.status}`]
                  : ["sv-ww-ai"];
              const attrs: Record<string, string> = {
                title: meta.tooltip,
                "data-sv-word": meta.id,
              };
              if (meta.gloss) {
                clsParts.push("sv-ww-cm");
                attrs["data-sv-gloss"] = meta.gloss;
              }
              spans.push({ from: absFrom, to: absTo, cls: clsParts.join(" "), attrs });
            }
          }

          const seenUnderlineRanges = new Set<string>();
          const addRangeMatches = (
            rawQuote: string,
            cls: string,
            attrs: Record<string, string>,
            dedupeUnderline = false
          ) => {
            const q = rawQuote.trim();
            if (q.length < 2) return;
            const pushSpan = (from: number, to: number) => {
              if (dedupeUnderline) {
                const key = `${from}:${to}`;
                if (seenUnderlineRanges.has(key)) return;
                seenUnderlineRanges.add(key);
              }
              spans.push({ from, to, cls, attrs });
            };
            let matchedAny = false;
            let idx = 0;
            while ((idx = slice.indexOf(q, idx)) !== -1) {
              pushSpan(startPos + idx, startPos + idx + q.length);
              matchedAny = true;
              idx += q.length;
            }
            if (!matchedAny && q.length >= 16) {
              const segments = q
                .split(/\n+/)
                .map((s) => s.trim())
                .filter((s) => s.length >= 6);
              const targets = segments.length > 0 ? segments : [q.slice(0, 28)];
              for (const seg of targets) {
                let sIdx = 0;
                while ((sIdx = slice.indexOf(seg, sIdx)) !== -1) {
                  pushSpan(startPos + sIdx, startPos + sIdx + seg.length);
                  sIdx += seg.length;
                }
              }
            }
          };

          for (const ann of annotations) {
            addRangeMatches(ann.quote, `sv-ann-hl sv-ann-${ann.color}`, {
              "data-sv-ann-id": ann.id,
              title: ann.note?.trim()
                ? ann.note.trim()
                : zh
                ? "Scholia 批注（点击查看）"
                : "Scholia annotation (click to view)",
            }, true);
          }

          for (const g of glosses) {
            addRangeMatches(g.quote ?? "", "sv-gloss-hl", {
              "data-sv-gloss-id": g.id,
              title: g.question?.trim()
                ? g.question.trim()
                : zh
                ? "Scholia AI 卡片（点击查看）"
                : "Scholia Gloss card (click to view)",
            }, true);
          }
        }

        if (spans.length === 0) return Decoration.none;
        spans.sort((a, b) => a.from - b.from || a.to - b.to);

        const builder = new RangeSetBuilder<Decoration>();
        for (const s of spans) {
          builder.add(
            s.from,
            s.to,
            Decoration.mark({
              class: s.cls,
              attributes: s.attrs,
            })
          );
        }
        return builder.finish();
      }
    },
    {
      decorations: (v) => v.decorations,
    }
  );

  return { extension: plugin, dispose: unsubscribe };
}

// MARK: Reading View Highlighter + Word Wise Ruby

const SKIP_TAGS = new Set([
  "CODE",
  "PRE",
  "SCRIPT",
  "STYLE",
  "TEXTAREA",
  "INPUT",
  "BUTTON",
  "SVG",
  "RUBY",
  "RT",
]);

function wrapQuoteRangesInContainer(
  container: HTMLElement,
  items: Array<{ quote: string; className: string; attrs: Record<string, string> }>,
  alreadySelectors: string
): void {
  const valid = items.filter((it) => it.quote.trim().length >= 2);
  if (valid.length === 0) return;

  const blocks = Array.from(
    container.querySelectorAll<HTMLElement>("p, li, blockquote, h1, h2, h3, h4, h5, h6, td")
  );
  const targets = blocks.length > 0 ? blocks : [container];

  for (const block of targets) {
    if (block.closest(".frontmatter, .metadata-container, code, pre")) continue;

    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest(`${alreadySelectors}, .frontmatter, .metadata-container, code, pre, rt`)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (parent.tagName === "SCRIPT" || parent.tagName === "STYLE" || parent.tagName === "BUTTON" || parent.tagName === "SVG") {
          return NodeFilter.FILTER_REJECT;
        }
        return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });

    const segments: Array<{ node: Text; start: number; end: number }> = [];
    let fullText = "";
    let cur: Node | null;
    while ((cur = walker.nextNode())) {
      const t = cur as Text;
      const val = t.nodeValue ?? "";
      if (!val) continue;
      const start = fullText.length;
      fullText += val;
      segments.push({ node: t, start, end: fullText.length });
    }
    if (!fullText || segments.length === 0) continue;

    const hits: Array<{ start: number; end: number; item: (typeof valid)[number] }> = [];
    for (const item of valid) {
      const q = item.quote.trim();
      let idx = fullText.indexOf(q);
      if (idx === -1 && q.length >= 16) {
        const firstSeg = q
          .split(/\n+/)
          .map((s) => s.trim())
          .find((s) => s.length >= 6);
        const probe = firstSeg || q.slice(0, 24);
        idx = fullText.indexOf(probe);
        if (idx !== -1) {
          hits.push({ start: idx, end: idx + probe.length, item });
          continue;
        }
      }
      while (idx !== -1) {
        hits.push({ start: idx, end: idx + q.length, item });
        idx = fullText.indexOf(q, idx + q.length);
      }
    }
    if (hits.length === 0) continue;

    // Deduplicate overlapping hits within the same block so text is never double-underlined
    hits.sort((a, b) => a.start - b.start || b.end - a.end);
    const dedupedHits: typeof hits = [];
    let maxEnd = -1;
    for (const h of hits) {
      if (h.start < maxEnd) continue;
      dedupedHits.push(h);
      maxEnd = h.end;
    }

    // Apply each hit onto the overlapping Text nodes (process from end to start so offsets stay valid)
    dedupedHits.sort((a, b) => b.start - a.start || b.end - a.end);
    for (const h of dedupedHits) {
      for (let i = segments.length - 1; i >= 0; i--) {
        const seg = segments[i];
        if (seg.end <= h.start || seg.start >= h.end) continue;
        const localStart = Math.max(0, h.start - seg.start);
        const localEnd = Math.min(seg.end - seg.start, h.end - seg.start);
        if (localEnd <= localStart) continue;

        const text = seg.node.nodeValue ?? "";
        const frag = document.createDocumentFragment();
        if (localStart > 0) frag.appendChild(document.createTextNode(text.slice(0, localStart)));

        const span = document.createElement("span");
        span.className = h.item.className;
        for (const [k, v] of Object.entries(h.item.attrs)) {
          span.setAttribute(k, v);
        }
        span.textContent = text.slice(localStart, localEnd);
        frag.appendChild(span);

        if (localEnd < text.length) frag.appendChild(document.createTextNode(text.slice(localEnd)));
        seg.node.parentNode?.replaceChild(frag, seg.node);
      }
    }
  }
}

export function highlightReadingContainer(
  container: HTMLElement,
  store: VocabStore,
  notePath?: string
): void {
  const annotations = notePath ? store.getAnnotations(notePath) : [];
  const glosses = notePath ? store.getGlosses(notePath) : [];
  const zh = store.settings.lang === "zh";

  // 1. Highlight Scholia NoteAnnotations across block elements
  if (annotations.length > 0) {
    wrapQuoteRangesInContainer(
      container,
      annotations.map((ann) => ({
        quote: ann.quote,
        className: `sv-ann-hl sv-ann-${ann.color}`,
        attrs: {
          "data-sv-ann-id": ann.id,
          title: ann.note?.trim()
            ? ann.note.trim()
            : zh
            ? "Scholia 批注（点击查看）"
            : "Scholia annotation (click to view)",
        },
      })),
      ".sv-ann-hl, .sv-gloss-hl"
    );
  }

  // 1b. Underline Scholia Gloss card quotes across block elements (matching gloss-cn .m-hl)
  if (glosses.length > 0) {
    wrapQuoteRangesInContainer(
      container,
      glosses.map((g) => ({
        quote: g.quote ?? "",
        className: "sv-gloss-hl",
        attrs: {
          "data-sv-gloss-id": g.id,
          title: g.question?.trim()
            ? g.question.trim()
            : zh
            ? "Scholia AI 卡片（点击查看）"
            : "Scholia Gloss card (click to view)",
        },
      })),
      ".sv-ann-hl, .sv-gloss-hl"
    );
  }

  // 2. Highlight saved vocabulary + Word Wise
  const { regex, byKey } = buildMatcher(store, notePath);
  if (!regex) return;

  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (
        parent.closest(
          ".sv-hl-word, .sv-ww-ruby, .sv-ww-ai, .frontmatter, .metadata-container, code, pre"
        )
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      const val = node.nodeValue;
      if (!val || !/[A-Za-z]/.test(val)) return NodeFilter.FILTER_SKIP;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const textNodes: Text[] = [];
  let cur: Node | null;
  while ((cur = walker.nextNode())) {
    textNodes.push(cur as Text);
  }

  for (const node of textNodes) {
    const text = node.nodeValue ?? "";
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    let lastIndex = 0;
    let frag: DocumentFragment | null = null;

    while ((m = regex.exec(text)) !== null) {
      const matched = m[0];
      const meta = byKey.get(matched.toLowerCase());
      if (!meta) continue;

      if (!frag) frag = document.createDocumentFragment();
      if (m.index > lastIndex) {
        frag.appendChild(document.createTextNode(text.slice(lastIndex, m.index)));
      }

      if (meta.gloss) {
        const ruby = document.createElement("ruby");
        ruby.className =
          meta.kind === "vocab"
            ? `sv-ww-ruby sv-hl-word sv-hl-${meta.status}`
            : "sv-ww-ruby sv-ww-ai";
        ruby.setAttribute("title", meta.tooltip);
        ruby.setAttribute("data-sv-word", meta.id);
        ruby.appendChild(document.createTextNode(matched));

        const rt = document.createElement("rt");
        rt.className = "sv-ww-rt";
        rt.textContent = meta.gloss;
        ruby.appendChild(rt);
        frag.appendChild(ruby);
      } else {
        const span = document.createElement("span");
        span.className = `sv-hl-word sv-hl-${meta.status}`;
        span.textContent = matched;
        span.setAttribute("title", meta.tooltip);
        span.setAttribute("data-sv-word", meta.id);
        frag.appendChild(span);
      }

      lastIndex = m.index + matched.length;
    }

    if (frag) {
      if (lastIndex < text.length) {
        frag.appendChild(document.createTextNode(text.slice(lastIndex)));
      }
      node.parentNode?.replaceChild(frag, node);
    }
  }
}

export function refreshAllReadingViews(app: App, store: VocabStore): void {
  const leaves = app.workspace.getLeavesOfType("markdown");
  for (const leaf of leaves) {
    const view = leaf.view;
    if (!(view instanceof MarkdownView)) continue;
    const previewEl = view.previewMode?.containerEl;
    if (!previewEl) continue;

    // Unwrap existing highlights, annotations, gloss underlines, and ruby glosses cleanly
    const existing = previewEl.querySelectorAll(
      "ruby.sv-ww-ruby, span.sv-hl-word, span.sv-ww-ai, span.sv-ann-hl, span.sv-gloss-hl"
    );
    const parents = new Set<Node>();
    existing.forEach((el) => {
      const parent = el.parentNode;
      if (!parent) return;
      let rawText = "";
      if (el.tagName === "RUBY") {
        // Only keep the base word text, drop <rt> gloss text
        el.childNodes.forEach((c) => {
          if (c.nodeType === Node.TEXT_NODE) rawText += c.nodeValue ?? "";
        });
      } else {
        rawText = el.textContent ?? "";
      }
      parent.replaceChild(document.createTextNode(rawText), el);
      parents.add(parent);
    });
    parents.forEach((p) => p.normalize());

    highlightReadingContainer(previewEl, store, view.file?.path);
  }
}
