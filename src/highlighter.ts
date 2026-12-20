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

          for (const ann of annotations) {
            const q = ann.quote.trim();
            if (q.length < 2) continue;
            let idx = 0;
            while ((idx = slice.indexOf(q, idx)) !== -1) {
              const absFrom = startPos + idx;
              const absTo = absFrom + q.length;
              spans.push({
                from: absFrom,
                to: absTo,
                cls: `sv-ann-hl sv-ann-${ann.color}`,
                attrs: {
                  "data-sv-ann-id": ann.id,
                  title: ann.note?.trim()
                    ? ann.note.trim()
                    : zh
                    ? "Scholia 批注（点击查看）"
                    : "Scholia annotation (click to view)",
                },
              });
              idx += q.length;
            }
          }

          for (const g of glosses) {
            const q = g.quote?.trim() ?? "";
            if (q.length < 2) continue;
            let idx = 0;
            while ((idx = slice.indexOf(q, idx)) !== -1) {
              const absFrom = startPos + idx;
              const absTo = absFrom + q.length;
              spans.push({
                from: absFrom,
                to: absTo,
                cls: "sv-gloss-hl",
                attrs: {
                  "data-sv-gloss-id": g.id,
                  title: g.question?.trim()
                    ? g.question.trim()
                    : zh
                    ? "Scholia AI 卡片（点击查看）"
                    : "Scholia Gloss card (click to view)",
                },
              });
              idx += q.length;
            }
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

export function highlightReadingContainer(
  container: HTMLElement,
  store: VocabStore,
  notePath?: string
): void {
  const annotations = notePath ? store.getAnnotations(notePath) : [];
  const zh = store.settings.lang === "zh";

  // 1. Highlight Scholia NoteAnnotations first so vocabulary/Word Wise can still apply inside them
  if (annotations.length > 0) {
    const validAnns = annotations.filter((a) => a.quote.trim().length >= 2);
    if (validAnns.length > 0) {
      const annWalker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          if (parent.closest(".sv-ann-hl, .frontmatter, .metadata-container, code, pre")) {
            return NodeFilter.FILTER_REJECT;
          }
          if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
          return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        },
      });
      const annNodes: Text[] = [];
      let curAnn: Node | null;
      while ((curAnn = annWalker.nextNode())) {
        annNodes.push(curAnn as Text);
      }

      for (const node of annNodes) {
        const text = node.nodeValue ?? "";
        const hits: Array<{ start: number; end: number; ann: (typeof validAnns)[number] }> = [];
        for (const ann of validAnns) {
          const q = ann.quote.trim();
          let idx = 0;
          while ((idx = text.indexOf(q, idx)) !== -1) {
            hits.push({ start: idx, end: idx + q.length, ann });
            idx += q.length;
          }
        }
        if (hits.length === 0) continue;
        hits.sort((a, b) => a.start - b.start || b.end - a.end);

        const frag = document.createDocumentFragment();
        let cursor = 0;
        for (const h of hits) {
          if (h.start < cursor) continue;
          if (h.start > cursor) {
            frag.appendChild(document.createTextNode(text.slice(cursor, h.start)));
          }
          const span = document.createElement("span");
          span.className = `sv-ann-hl sv-ann-${h.ann.color}`;
          span.setAttribute("data-sv-ann-id", h.ann.id);
          span.setAttribute(
            "title",
            h.ann.note?.trim()
              ? h.ann.note.trim()
              : zh
              ? "Scholia 批注（点击查看）"
              : "Scholia annotation (click to view)"
          );
          span.textContent = text.slice(h.start, h.end);
          frag.appendChild(span);
          cursor = h.end;
        }
        if (cursor < text.length) {
          frag.appendChild(document.createTextNode(text.slice(cursor)));
        }
        node.parentNode?.replaceChild(frag, node);
      }
    }
  }

  // 1b. Underline Scholia Gloss card quotes (matching gloss-cn .m-hl)
  const glosses = notePath ? store.getGlosses(notePath) : [];
  if (glosses.length > 0) {
    const validGlosses = glosses.filter((g) => (g.quote?.trim().length ?? 0) >= 2);
    if (validGlosses.length > 0) {
      const gWalker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          if (parent.closest(".sv-gloss-hl, .frontmatter, .metadata-container, code, pre")) {
            return NodeFilter.FILTER_REJECT;
          }
          if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
          return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        },
      });
      const gNodes: Text[] = [];
      let curG: Node | null;
      while ((curG = gWalker.nextNode())) {
        gNodes.push(curG as Text);
      }

      for (const node of gNodes) {
        const text = node.nodeValue ?? "";
        const hits: Array<{ start: number; end: number; g: (typeof validGlosses)[number] }> = [];
        for (const g of validGlosses) {
          const q = g.quote!.trim();
          let idx = 0;
          while ((idx = text.indexOf(q, idx)) !== -1) {
            hits.push({ start: idx, end: idx + q.length, g });
            idx += q.length;
          }
        }
        if (hits.length === 0) continue;
        hits.sort((a, b) => a.start - b.start || b.end - a.end);

        const frag = document.createDocumentFragment();
        let cursor = 0;
        for (const h of hits) {
          if (h.start < cursor) continue;
          if (h.start > cursor) {
            frag.appendChild(document.createTextNode(text.slice(cursor, h.start)));
          }
          const span = document.createElement("span");
          span.className = "sv-gloss-hl";
          span.setAttribute("data-sv-gloss-id", h.g.id);
          span.setAttribute(
            "title",
            h.g.question?.trim()
              ? h.g.question.trim()
              : zh
              ? "Scholia AI 卡片（点击查看）"
              : "Scholia Gloss card (click to view)"
          );
          span.textContent = text.slice(h.start, h.end);
          frag.appendChild(span);
          cursor = h.end;
        }
        if (cursor < text.length) {
          frag.appendChild(document.createTextNode(text.slice(cursor)));
        }
        node.parentNode?.replaceChild(frag, node);
      }
    }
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
